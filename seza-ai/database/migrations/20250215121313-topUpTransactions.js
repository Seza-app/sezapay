"use strict";
const table = "topUpTransactions";
module.exports = {
  up: (queryInterface, Sequelize) => {
    return queryInterface.createTable(table, {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      type: {
        type: Sequelize.ENUM("airTime" , "data"),
        defaultValue:"airTime",
        allowNull: false,
      },
      transactionId: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      senderCurrency: {
        allowNull: false,
        type: Sequelize.STRING(3),
      },
      receiverName: {
        type: Sequelize.STRING,
        allowNull: true,
      },
      receiverPhone: {
        allowNull: false,
        type: Sequelize.STRING,
      },
      receiverCountryIso: {
        allowNull: true,
        type: Sequelize.STRING(2),
      },
      receiverCurrency: {
        allowNull: false,
        type: Sequelize.STRING(3),
      },
      receiverProviderCode: {
        allowNull: false,
        type: Sequelize.STRING,
      },
      topUpAmount: {
        allowNull: false,
        type: Sequelize.DECIMAL(10, 2),
        defaultValue:0
      },
      amountInReceiverCurrency: {
        allowNull: false,
        type: Sequelize.DECIMAL(10, 2),
        defaultValue:0
      },
      totalAmount: {
        allowNull: false,
        type: Sequelize.DECIMAL(10, 2),
        defaultValue:0
      },       
      stripeIntentId: {
        allowNull: false,
        type: Sequelize.STRING,
      },
      refundDate: {
        allowNull: true,
        type: Sequelize.INTEGER,
      },
      status: {
        allowNull: false,
        type: Sequelize.ENUM("pending" ,"declined" , "completed"),
        defaultValue:"pending"
      },
      errorMessage: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      errorCode: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      fkUserId: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
      archive: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue:false
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
    });
  },
  down: (queryInterface) => {
    return queryInterface.dropTable(table);
  },
};
