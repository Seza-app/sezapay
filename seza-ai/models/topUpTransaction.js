("use strict");
const moment = require("moment");
const { Op } = require("sequelize");
const { TOP_UP_TYPES } = require("../constants");

module.exports = (sequelize, DataTypes) => {
  const TopUpTransaction = sequelize.define(
    "topUpTransactions",
    {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
      },
      type: {
        type: DataTypes.ENUM(TOP_UP_TYPES.AIR_TIME , TOP_UP_TYPES.DATA),
        defaultValue:"airTime",
        allowNull: false,
      },
      transactionId: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      description: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      senderCurrency: {
        allowNull: false,
        defaultValue:'USD',
        type: DataTypes.STRING(3),
      },
      receiverName: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      receiverPhone: {
        allowNull: false,
        type: DataTypes.STRING,
      },
      receiverCountryIso: {
        allowNull: false,
        type: DataTypes.STRING(2),
      },
      receiverCurrency: {
        allowNull: true,
        type: DataTypes.STRING(3),
      },
      receiverProviderCode: {
        allowNull: false,
        type: DataTypes.STRING,
      },
      topUpAmount: {
        allowNull: false,
        type: DataTypes.DECIMAL(10, 2),
        defaultValue:0
      },
      amountInReceiverCurrency:{
          allowNull: false,
          type: DataTypes.DECIMAL(10, 2),
          defaultValue:0
        },
      totalAmount: {
        allowNull: false,
        type: DataTypes.DECIMAL(10, 2),
        defaultValue:0
      },       
      stripeIntentId: {
        allowNull: false,
        type: DataTypes.STRING,
      },
      refundDate: {
        allowNull: true,
        type: DataTypes.INTEGER,
      },
      status: {
        allowNull: false,
        type: DataTypes.ENUM("pending" ,"declined" , "completed"),
        defaultValue:"pending"
      },
      errorMessage: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      errorCode: {
        allowNull: true,
        type: DataTypes.STRING,
      },
      fkUserId: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
      archive: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue:false
      },
      createdAt: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
      updatedAt: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
    },
    {}
  );
  TopUpTransaction.beforeCreate((topUpTransaction) => {
    topUpTransaction.dataValues.createdAt = moment().utc().unix();
    topUpTransaction.dataValues.updatedAt = moment().utc().unix();
  });
  TopUpTransaction.beforeUpdate((topUpTransaction) => {
    topUpTransaction.dataValues.updatedAt = moment().utc().unix();
  });
  TopUpTransaction.createOne = async (topUpTransactionData) => {
    return  TopUpTransaction.create(topUpTransactionData);
  };
  TopUpTransaction.get = async (id, attributes) => {
    return await TopUpTransaction.findOne({
      attributes: attributes,
      where: {
        id,
        archive: false,
      },
    });
  };
  TopUpTransaction.getAll = async (userId , type) => {
    const whereCondition = {
      fkUserId:userId,
      archive: false,
    }
console.log("type -------- " , type)
    if(type == TOP_UP_TYPES.AIR_TIME){
       whereCondition.type = TOP_UP_TYPES.AIR_TIME;
    }
    if(type == TOP_UP_TYPES.DATA){
      whereCondition.type = TOP_UP_TYPES.DATA
    }
    return  TopUpTransaction.findAll({
      attributes:{exclude:["transactionId" , "stripeIntentId"]},
      where:whereCondition, 
      order: [["createdAt", "DESC"]],
    });
  };
  TopUpTransaction.getDataForMainScreen = async (userId) => {
    const topUpHistory = await TopUpTransaction.findAll({
      attributes:{exclude:["transactionId" , "stripeIntentId"]},
      where: {
        fkUserId: userId,
      },
      limit: 3,
      order: [["createdAt", "DESC"]],
    });
    const thirtyDaysAgo = moment().subtract(30, "days").unix();
    const topUpSummary = await TopUpTransaction.findAll({
      attributes: [
        [sequelize.literal('COALESCE(CAST(SUM(totalAmount) AS DOUBLE), 0)'), 'totalAmount'], 
        [sequelize.fn("COUNT", sequelize.col("id")), "transactionCount"],
      ],
      where: {
        status: "completed",
        fkUserId: userId,
        createdAt: {
          [Op.gte]: thirtyDaysAgo,
        },
      },
    });
    
   return {topUpSummary , topUpHistory};
  };
  TopUpTransaction.getByCondition = async (whereCondition, attributes) => {
    return await TopUpTransaction.findOne({
      attributes: attributes,
      where: whereCondition
    });
  };
  return TopUpTransaction;
};
