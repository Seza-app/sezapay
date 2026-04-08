("use strict");
const moment = require("moment");
module.exports = (sequelize, DataTypes) => {
  const Models = sequelize.models;
  const Favorite = sequelize.define(
    "favorites",
    {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: DataTypes.INTEGER,
      },
      fullName: {
        type: DataTypes.STRING,
        allowNull: true,
      },
      phoneNumber: {
        allowNull: false,
        type: DataTypes.STRING,
      },
      fkUserId: {
        allowNull: false,
        type: DataTypes.INTEGER,
      },
      countryIso:{
        allowNull: true,
        type: DataTypes.STRING(2),
      },
      providerCode:{
        allowNull: true,
        type: DataTypes.STRING(10),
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
      }
    },
    {}
  );
  Favorite.beforeCreate((favorite) => {
    favorite.dataValues.createdAt = moment().utc().unix();
    favorite.dataValues.updatedAt = moment().utc().unix();
  });
  Favorite.beforeUpdate((favorite) => {
    favorite.dataValues.updatedAt = moment().utc().unix();
  });
  Favorite.associate = (models) => {
    Favorite.hasOne(models.TopUpTransactions, { 
      foreignKey: "receiverPhone",
      sourceKey:"phoneNumber",
      as:"lastTopUp"
     });
  };
  Favorite.createOne = async (favoriteData) => {
    return  Favorite.create(favoriteData);
  };
  Favorite.findOrCreateOne = async (favoriteData) => {
    return Favorite.findOrCreate({
      where: { phoneNumber: favoriteData.phoneNumber }, 
      defaults: favoriteData
    });
  };
  Favorite.get = async (id, attributes) => {
    return await Favorite.findOne({
      attributes: attributes,
      where: {
        id,
        archive: false,
      },
    });
  };
  Favorite.getAll = async (userId) => {
    const query = `
        SELECT 
            f.id AS favoriteId, f.fullName, f.phoneNumber, f.countryIso, 
            f.providerCode, f.fkUserId AS favoriteUserId, f.archive AS favoriteArchive, 
            f.createdAt AS favoriteCreatedAt, f.updatedAt AS favoriteUpdatedAt,

            t.id AS topupId, t.senderCurrency, t.receiverName, t.receiverPhone, 
            t.receiverCountryIso, t.receiverCurrency, t.receiverProviderCode, 
            t.topUpAmount, t.amountInReceiverCurrency, t.totalAmount, 
            t.refundDate, t.status, t.errorMessage, t.errorCode, 
            t.fkUserId AS topupUserId, t.archive AS topupArchive, 
            t.createdAt AS topupCreatedAt, t.updatedAt AS topupUpdatedAt 

        FROM favorites f
        LEFT JOIN topUpTransactions t 
        ON f.phoneNumber = t.receiverPhone 
        AND f.fkUserId = t.fkUserId
        WHERE f.fkUserId = :userId 
        AND t.status NOT IN ('declined')
        AND t.createdAt = (
            SELECT MAX(t2.createdAt) 
            FROM topUpTransactions t2 
            WHERE t2.receiverPhone = f.phoneNumber 
            AND t2.fkUserId = f.fkUserId
            AND t2.status NOT IN ('declined')
        );
    `;

    return await sequelize.query(query, {
        replacements: { userId },
        type: sequelize.QueryTypes.SELECT
    });
};


  Favorite.getByCondition = async (whereCondition, attributes) => {
    return await Favorite.findOne({
      attributes: attributes,
      where: whereCondition
    });
  };
  return Favorite;
};
